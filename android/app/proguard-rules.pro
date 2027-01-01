# Preserve JavaScript bridge methods if R8/ProGuard minification is ever enabled.
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes JavascriptInterface
