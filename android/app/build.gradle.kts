plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

fun propOrEnv(propName: String, envName: String, fallback: String): String {
    val fromProp = providers.gradleProperty(propName).orNull?.trim()
    if (!fromProp.isNullOrEmpty()) return fromProp
    val fromEnv = System.getenv(envName)?.trim()
    if (!fromEnv.isNullOrEmpty()) return fromEnv
    return fallback
}

fun escapeBuildConfigString(raw: String): String =
    raw.replace("\\", "\\\\").replace("\"", "\\\"")

val echoAppUrl = propOrEnv("echoAppUrl", "ECHO_APP_URL", "https://echo.example.com")
val echoVersionCode = propOrEnv("echoVersionCode", "ECHO_VERSION_CODE", "1").toIntOrNull()?.coerceAtLeast(1) ?: 1
val echoVersionName = propOrEnv("echoVersionName", "ECHO_VERSION_NAME", "1.0.0")

val keystorePath = propOrEnv("androidKeystorePath", "ANDROID_KEYSTORE_PATH", "")
val keystorePassword = propOrEnv("androidKeystorePassword", "ANDROID_KEYSTORE_PASSWORD", "")
val keyAliasValue = propOrEnv("androidKeyAlias", "ANDROID_KEY_ALIAS", "")
val keyPasswordValue = propOrEnv("androidKeyPassword", "ANDROID_KEY_PASSWORD", "")
val hasReleaseSigning = keystorePath.isNotEmpty()
    && file(keystorePath).isFile
    && keystorePassword.isNotEmpty()
    && keyAliasValue.isNotEmpty()
    && keyPasswordValue.isNotEmpty()

android {
    namespace = "com.echo.webview"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.echo.webview"
        minSdk = 26
        targetSdk = 35
        versionCode = echoVersionCode
        versionName = echoVersionName

        buildConfigField("String", "ECHO_APP_URL", "\"${escapeBuildConfigString(echoAppUrl)}\"")
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(keystorePath)
                storePassword = keystorePassword
                keyAlias = keyAliasValue
                keyPassword = keyPasswordValue
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
        debug {
            isMinifyEnabled = false
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
}
