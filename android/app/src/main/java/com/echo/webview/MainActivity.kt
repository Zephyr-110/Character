package com.echo.webview

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.view.HapticFeedbackConstants
import android.view.View
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.JsResult
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class MainActivity : AppCompatActivity() {

    private lateinit var rootContainer: View
    private lateinit var webView: WebView
    private lateinit var progressBar: ProgressBar
    private lateinit var offlineView: View
    private lateinit var offlineDetail: TextView
    private lateinit var retryButton: Button

    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var lastBackPressedMs: Long = 0L
    private var hasMainFrameError: Boolean = false
    private var pendingLegacySave: PendingSave? = null
    private var pendingInstallApk: File? = null

    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val isDownloadingApk = AtomicBoolean(false)

    private data class PendingSave(val filename: String, val mimeType: String, val bytes: ByteArray)

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val callback = filePathCallback
        filePathCallback = null
        if (callback == null) return@registerForActivityResult

        val uris: Array<Uri>? = if (result.resultCode == RESULT_OK) {
            val data = result.data
            val clipData = data?.clipData
            when {
                clipData != null && clipData.itemCount > 0 -> {
                    Array(clipData.itemCount) { i -> clipData.getItemAt(i).uri }
                }
                data?.data != null -> arrayOf(data.data!!)
                else -> WebChromeClient.FileChooserParams.parseResult(result.resultCode, data)
            }
        } else {
            null
        }
        callback.onReceiveValue(uris)
    }

    private val legacyStoragePermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        val pending = pendingLegacySave
        pendingLegacySave = null
        if (pending == null) return@registerForActivityResult
        ioExecutor.execute {
            if (granted) {
                writeLegacyPublicFile(pending.filename, pending.mimeType, pending.bytes)
            } else {
                writeAppExternalFallback(pending.filename, pending.bytes)
            }
        }
    }

    private val installPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) {
        val apk = pendingInstallApk
        pendingInstallApk = null
        if (apk != null && apk.isFile) {
            if (packageManager.canRequestPackageInstalls()) {
                launchApkInstaller(apk)
            } else {
                showToast("未开启安装未知应用权限，请在系统设置中授权后再点更新。")
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        configureSystemBars()
        setContentView(R.layout.activity_main)

        rootContainer = findViewById(R.id.root_container)
        webView = findViewById(R.id.web_view)
        progressBar = findViewById(R.id.progress_bar)
        offlineView = findViewById(R.id.offline_view)
        offlineDetail = findViewById(R.id.offline_detail)
        retryButton = findViewById(R.id.retry_button)

        applyEdgeInsets()
        setupWebView()
        setupBackNavigation()

        retryButton.setOnClickListener {
            hideOfflineOverlay()
            val target = webView.url?.takeIf { isSameOrigin(it, BuildConfig.ECHO_APP_URL) }
                ?: BuildConfig.ECHO_APP_URL
            webView.loadUrl(target)
        }

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState)
        } else {
            webView.loadUrl(BuildConfig.ECHO_APP_URL)
        }
    }

    private fun configureSystemBars() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.isAppearanceLightStatusBars = false
        controller.isAppearanceLightNavigationBars = false
    }

    private fun applyEdgeInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime()
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(webView, false)

        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            allowFileAccess = false
            allowContentAccess = true
            mediaPlaybackRequiresUserGesture = false
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            loadWithOverviewMode = true
            useWideViewPort = true
        }

        webView.addJavascriptInterface(AndroidBridge(), "AndroidBridge")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                val targetUri = request?.url ?: return false
                val targetUrl = targetUri.toString()
                if (isSameOrigin(targetUrl, BuildConfig.ECHO_APP_URL)) {
                    return false
                }
                openExternalUri(targetUri)
                return true
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                hasMainFrameError = false
                progressBar.visibility = View.VISIBLE
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                progressBar.visibility = View.GONE
                if (!hasMainFrameError) {
                    hideOfflineOverlay()
                }
                CookieManager.getInstance().flush()
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                if (request?.isForMainFrame == true) {
                    hasMainFrameError = true
                    progressBar.visibility = View.GONE
                    val desc = error?.description?.toString()?.takeIf { it.isNotBlank() }
                    showOfflineOverlay(desc)
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                if (newProgress >= 100) {
                    progressBar.visibility = View.GONE
                } else {
                    progressBar.visibility = View.VISIBLE
                    progressBar.progress = newProgress
                }
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback

                val accepted = normalizeAcceptTypes(fileChooserParams?.acceptTypes)
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = if (accepted.size == 1) accepted[0] else "*/*"
                    if (accepted.size > 1) {
                        putExtra(Intent.EXTRA_MIME_TYPES, accepted.toTypedArray())
                    }
                    if (fileChooserParams?.mode == FileChooserParams.MODE_OPEN_MULTIPLE) {
                        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                }

                return try {
                    fileChooserLauncher.launch(intent)
                    true
                } catch (_: Exception) {
                    this@MainActivity.filePathCallback?.onReceiveValue(null)
                    this@MainActivity.filePathCallback = null
                    showToast("无法打开系统文件选择器。")
                    false
                }
            }

            override fun onJsAlert(
                view: WebView?,
                url: String?,
                message: String?,
                result: JsResult?
            ): Boolean {
                if (result == null) return false
                if (isFinishing || isDestroyed) {
                    result.cancel()
                    return true
                }
                var handled = false
                val complete = {
                    if (!handled) {
                        handled = true
                        result.confirm()
                    }
                }
                AlertDialog.Builder(this@MainActivity)
                    .setTitle(R.string.app_name)
                    .setMessage(message ?: "")
                    .setPositiveButton("确定") { _, _ -> complete() }
                    .setOnCancelListener { complete() }
                    .setOnDismissListener { complete() }
                    .show()
                return true
            }

            override fun onJsConfirm(
                view: WebView?,
                url: String?,
                message: String?,
                result: JsResult?
            ): Boolean {
                if (result == null) return false
                if (isFinishing || isDestroyed) {
                    result.cancel()
                    return true
                }
                var handled = false
                val complete: (Boolean) -> Unit = { confirmed ->
                    if (!handled) {
                        handled = true
                        if (confirmed) result.confirm() else result.cancel()
                    }
                }
                AlertDialog.Builder(this@MainActivity)
                    .setTitle(R.string.app_name)
                    .setMessage(message ?: "")
                    .setPositiveButton("确定") { _, _ -> complete(true) }
                    .setNegativeButton("取消") { _, _ -> complete(false) }
                    .setOnCancelListener { complete(false) }
                    .setOnDismissListener { complete(false) }
                    .show()
                return true
            }
        }
    }

    private fun normalizeAcceptTypes(rawTypes: Array<String>?): List<String> {
        if (rawTypes == null || rawTypes.isEmpty()) {
            return listOf("image/*", "application/json")
        }
        val mapped = rawTypes
            .flatMap { it.split(",") }
            .map { it.trim().lowercase(Locale.ROOT) }
            .filter { it.isNotEmpty() }
            .map { item ->
                when {
                    item == ".json" -> "application/json"
                    item == ".jpg" || item == ".jpeg" -> "image/jpeg"
                    item == ".png" -> "image/png"
                    item == ".webp" -> "image/webp"
                    item.contains("/") -> item
                    else -> "*/*"
                }
            }
            .distinct()
        return if (mapped.isEmpty()) listOf("image/*", "application/json") else mapped
    }

    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (offlineView.visibility != View.VISIBLE && webView.canGoBack()) {
                    webView.goBack()
                    return
                }
                val now = System.currentTimeMillis()
                if (now - lastBackPressedMs <= 2000L) {
                    finish()
                } else {
                    lastBackPressedMs = now
                    showToast("再按一次退出 Echo")
                }
            }
        })
    }

    private fun showOfflineOverlay(detail: String?) {
        offlineDetail.text = if (!detail.isNullOrBlank()) {
            "${getString(R.string.offline_desc)}\n($detail)"
        } else {
            getString(R.string.offline_desc)
        }
        offlineView.visibility = View.VISIBLE
    }

    private fun hideOfflineOverlay() {
        offlineView.visibility = View.GONE
    }

    private fun openExternalUri(uri: Uri) {
        val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return
        if (scheme !in setOf("https", "http", "mailto", "tel")) return
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri))
        } catch (_: ActivityNotFoundException) {
            showToast("未找到可打开该链接的应用。")
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onPause() {
        super.onPause()
        CookieManager.getInstance().flush()
    }

    override fun onStop() {
        super.onStop()
        CookieManager.getInstance().flush()
    }

    override fun onDestroy() {
        filePathCallback?.onReceiveValue(null)
        filePathCallback = null
        ioExecutor.shutdownNow()
        webView.stopLoading()
        webView.removeJavascriptInterface("AndroidBridge")
        webView.destroy()
        super.onDestroy()
    }

    private fun isCurrentWebViewSameOrigin(): Boolean {
        var currentUrl: String? = null
        val latch = CountDownLatch(1)
        runOnUiThread {
            if (!isDestroyed) {
                currentUrl = webView.url
            }
            latch.countDown()
        }
        latch.await(1500L, TimeUnit.MILLISECONDS)
        return isSameOrigin(currentUrl, BuildConfig.ECHO_APP_URL)
    }

    private fun isSameOrigin(candidateUrl: String?, baseUrl: String): Boolean {
        if (candidateUrl.isNullOrBlank()) return false
        val a = Uri.parse(candidateUrl)
        val b = Uri.parse(baseUrl)
        val schemeA = a.scheme?.lowercase(Locale.ROOT) ?: return false
        val schemeB = b.scheme?.lowercase(Locale.ROOT) ?: return false
        val hostA = a.host?.lowercase(Locale.ROOT) ?: return false
        val hostB = b.host?.lowercase(Locale.ROOT) ?: return false
        if (schemeA != schemeB || hostA != hostB) return false
        return effectivePort(a, schemeA) == effectivePort(b, schemeB)
    }

    private fun effectivePort(uri: Uri, scheme: String): Int {
        if (uri.port != -1) return uri.port
        return when (scheme) {
            "https" -> 443
            "http" -> 80
            else -> -1
        }
    }

    private fun sanitizeFilename(raw: String?): String {
        val base = raw
            ?.replace('\\', '/')
            ?.substringAfterLast('/')
            ?.replace(Regex("[\\u0000-\\u001F:*?\"<>|]"), "_")
            ?.replace("..", "_")
            ?.trim(' ', '.')
            .orEmpty()
        val safe = base.take(120)
        return if (safe.isEmpty()) "echo-export" else safe
    }

    private fun showToast(message: String) {
        runOnUiThread {
            if (!isFinishing && !isDestroyed) {
                Toast.makeText(applicationContext, message, Toast.LENGTH_SHORT).show()
            }
        }
    }

    private inner class AndroidBridge {

        @JavascriptInterface
        fun getAppVersion(): String {
            if (!isCurrentWebViewSameOrigin()) return "{}"
            return JSONObject()
                .put("versionCode", BuildConfig.VERSION_CODE)
                .put("versionName", BuildConfig.VERSION_NAME)
                .toString()
        }

        @JavascriptInterface
        fun haptic(kind: String?) {
            val constant = when (kind?.lowercase(Locale.ROOT)) {
                "tap", "light", "tick", "select" -> HapticFeedbackConstants.CLOCK_TICK
                "medium", "send", "impact" -> HapticFeedbackConstants.CONTEXT_CLICK
                "long", "menu" -> HapticFeedbackConstants.LONG_PRESS
                "success", "confirm" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    HapticFeedbackConstants.CONFIRM
                } else {
                    HapticFeedbackConstants.CONTEXT_CLICK
                }
                "warning", "error", "reject" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    HapticFeedbackConstants.REJECT
                } else {
                    HapticFeedbackConstants.LONG_PRESS
                }
                else -> HapticFeedbackConstants.CLOCK_TICK
            }
            runOnUiThread {
                if (!isFinishing && !isDestroyed && isSameOrigin(webView.url, BuildConfig.ECHO_APP_URL)) {
                    webView.performHapticFeedback(constant)
                }
            }
        }

        @JavascriptInterface
        fun saveFile(filename: String?, mimeType: String?, base64Data: String?) {
            if (!isCurrentWebViewSameOrigin()) return
            if (base64Data.isNullOrBlank() || base64Data.length > 70 * 1024 * 1024) {
                showToast("文件为空或体积超出限制。")
                return
            }
            val safeName = sanitizeFilename(filename)
            val safeMime = mimeType?.trim()?.takeIf { it.contains("/") } ?: "application/octet-stream"

            ioExecutor.execute {
                val bytes = try {
                    Base64.decode(base64Data, Base64.DEFAULT)
                } catch (_: IllegalArgumentException) {
                    showToast("文件编码无效，保存失败。")
                    return@execute
                }
                if (bytes.isEmpty()) {
                    showToast("文件内容为空。")
                    return@execute
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    writeMediaStoreFile(safeName, safeMime, bytes)
                } else {
                    val granted = ContextCompat.checkSelfPermission(
                        this@MainActivity,
                        Manifest.permission.WRITE_EXTERNAL_STORAGE
                    ) == PackageManager.PERMISSION_GRANTED
                    if (granted) {
                        writeLegacyPublicFile(safeName, safeMime, bytes)
                    } else {
                        runOnUiThread {
                            pendingLegacySave = PendingSave(safeName, safeMime, bytes)
                            legacyStoragePermissionLauncher.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                        }
                    }
                }
            }
        }

        @JavascriptInterface
        fun downloadAndInstallApk(relativeOrFullUrl: String?) {
            if (!isCurrentWebViewSameOrigin()) return
            val targetRaw = relativeOrFullUrl?.trim().orEmpty()
            if (targetRaw.isEmpty()) return

            val resolvedUrl = try {
                URI(BuildConfig.ECHO_APP_URL).resolve(targetRaw).toString()
            } catch (_: Exception) {
                showToast("更新地址无效。")
                return
            }
            if (!isSameOrigin(resolvedUrl, BuildConfig.ECHO_APP_URL)) {
                showToast("已拦截非同源更新地址。")
                return
            }
            if (!isDownloadingApk.compareAndSet(false, true)) {
                showToast("安装包正在后台下载中，请稍候…")
                return
            }

            ioExecutor.execute {
                try {
                    downloadApkToCacheAndInstall(resolvedUrl)
                } finally {
                    isDownloadingApk.set(false)
                }
            }
        }
    }

    private fun writeMediaStoreFile(filename: String, mimeType: String, bytes: ByteArray) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
        val isImage = mimeType.startsWith("image/")
        val collection = if (isImage) {
            MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        } else {
            MediaStore.Downloads.EXTERNAL_CONTENT_URI
        }
        val relPath = if (isImage) {
            "${Environment.DIRECTORY_PICTURES}/Echo"
        } else {
            "${Environment.DIRECTORY_DOWNLOADS}/Echo"
        }
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, filename)
            put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
            put(MediaStore.MediaColumns.RELATIVE_PATH, relPath)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val resolver = contentResolver
        val itemUri = resolver.insert(collection, values)
        if (itemUri == null) {
            showToast("保存文件失败，无法创建系统文件。")
            return
        }
        try {
            resolver.openOutputStream(itemUri)?.use { out ->
                out.write(bytes)
                out.flush()
            } ?: throw IllegalStateException("OutputStream unavailable")
            values.clear()
            values.put(MediaStore.MediaColumns.IS_PENDING, 0)
            resolver.update(itemUri, values, null, null)
            showToast(if (isImage) "已保存到相册：$filename" else "已保存到下载目录：$filename")
        } catch (_: Exception) {
            resolver.delete(itemUri, null, null)
            showToast("写入文件失败，请稍后重试。")
        }
    }

    @Suppress("DEPRECATION")
    private fun writeLegacyPublicFile(filename: String, mimeType: String, bytes: ByteArray) {
        val isImage = mimeType.startsWith("image/")
        val rootDir = Environment.getExternalStoragePublicDirectory(
            if (isImage) Environment.DIRECTORY_PICTURES else Environment.DIRECTORY_DOWNLOADS
        )
        val targetDir = File(rootDir, "Echo").apply { mkdirs() }
        val targetFile = uniqueFile(targetDir, filename)
        try {
            FileOutputStream(targetFile).use { it.write(bytes) }
            if (isImage) {
                MediaScannerConnection.scanFile(
                    applicationContext,
                    arrayOf(targetFile.absolutePath),
                    arrayOf(mimeType),
                    null
                )
            }
            showToast(if (isImage) "已保存到相册：${targetFile.name}" else "已保存到下载目录：${targetFile.name}")
        } catch (_: Exception) {
            writeAppExternalFallback(filename, bytes)
        }
    }

    private fun writeAppExternalFallback(filename: String, bytes: ByteArray) {
        val dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: filesDir
        val targetFile = uniqueFile(dir, filename)
        try {
            FileOutputStream(targetFile).use { it.write(bytes) }
            showToast("已保存到应用目录：${targetFile.name}")
        } catch (_: Exception) {
            showToast("保存文件失败，请检查存储空间。")
        }
    }

    private fun uniqueFile(dir: File, filename: String): File {
        var candidate = File(dir, filename)
        if (!candidate.exists()) return candidate
        val dot = filename.lastIndexOf('.')
        val stem = if (dot > 0) filename.substring(0, dot) else filename
        val ext = if (dot > 0) filename.substring(dot) else ""
        var index = 1
        while (candidate.exists() && index < 1000) {
            candidate = File(dir, "${stem}_$index$ext")
            index++
        }
        return candidate
    }

    private fun downloadApkToCacheAndInstall(startUrl: String) {
        showToast("正在下载新版本安装包…")
        val updatesDir = File(cacheDir, "updates").apply { mkdirs() }
        val tempFile = File(updatesDir, "echo-update.apk.part")
        val finalFile = File(updatesDir, "echo-update.apk")

        var currentUrl = startUrl
        var conn: HttpURLConnection? = null
        try {
            var redirects = 0
            while (true) {
                conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    instanceFollowRedirects = false
                    connectTimeout = 15000
                    readTimeout = 30000
                    val cookie = CookieManager.getInstance().getCookie(currentUrl)
                    if (!cookie.isNullOrBlank()) {
                        setRequestProperty("Cookie", cookie)
                    }
                }
                val status = conn.responseCode
                if (status in listOf(301, 302, 303, 307, 308)) {
                    val loc = conn.getHeaderField("Location")
                    conn.disconnect()
                    if (loc.isNullOrBlank() || redirects >= 3) {
                        showToast("更新包重定向异常，请稍后重试。")
                        return
                    }
                    val nextUrl = URI(currentUrl).resolve(loc).toString()
                    if (!isSameOrigin(nextUrl, BuildConfig.ECHO_APP_URL)) {
                        showToast("已拦截跨源重定向更新。")
                        return
                    }
                    currentUrl = nextUrl
                    redirects++
                    continue
                }
                if (status != HttpURLConnection.HTTP_OK) {
                    showToast("下载更新失败（HTTP $status）。")
                    return
                }
                break
            }

            val totalBytes = conn?.contentLengthLong ?: -1L
            var downloaded = 0L
            var lastMilestone = 0

            conn!!.inputStream.use { input ->
                FileOutputStream(tempFile).use { output ->
                    val buf = ByteArray(8192)
                    while (true) {
                        val read = input.read(buf)
                        if (read < 0) break
                        output.write(buf, 0, read)
                        downloaded += read
                        if (totalBytes > 0) {
                            val pct = ((downloaded * 100L) / totalBytes).toInt()
                            val milestone = (pct / 25) * 25
                            if (milestone in 25..75 && milestone > lastMilestone) {
                                lastMilestone = milestone
                                showToast("更新包下载进度：$milestone%")
                            }
                        }
                    }
                    output.flush()
                }
            }

            if (downloaded <= 0L || (totalBytes > 0L && downloaded != totalBytes)) {
                tempFile.delete()
                showToast(if (downloaded <= 0L) "下载的安装包为空，请重试。" else "安装包下载不完整，请检查网络后重试。")
                return
            }
            if (finalFile.exists()) finalFile.delete()
            if (!tempFile.renameTo(finalFile)) {
                tempFile.copyTo(finalFile, overwrite = true)
                tempFile.delete()
            }

            showToast("下载完成，正在拉起系统安装器…")
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                if (packageManager.canRequestPackageInstalls()) {
                    launchApkInstaller(finalFile)
                } else {
                    pendingInstallApk = finalFile
                    showToast("请先开启「允许安装未知应用」，返回后将自动继续安装。")
                    val settingsIntent = Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:$packageName")
                    )
                    try {
                        installPermissionLauncher.launch(settingsIntent)
                    } catch (_: Exception) {
                        showToast("请前往系统设置授予 Echo 安装应用权限。")
                    }
                }
            }
        } catch (_: Exception) {
            tempFile.delete()
            showToast("下载安装包失败，请检查网络后重试。")
        } finally {
            conn?.disconnect()
        }
    }

    private fun launchApkInstaller(apkFile: File) {
        try {
            val contentUri = FileProvider.getUriForFile(
                this,
                "${BuildConfig.APPLICATION_ID}.fileprovider",
                apkFile
            )
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(contentUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(intent)
        } catch (_: Exception) {
            showToast("无法拉起系统安装器，请检查安装权限。")
        }
    }
}
