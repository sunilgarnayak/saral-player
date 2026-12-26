plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "com.saralsoftware.saralplayer"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.saralsoftware.saralplayer"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
    }

    signingConfigs {
        create("release") {
            // Play upload key. Provide via env (CI) or a local keystore file; falls back to
            // the committed debug-style key so a signed AAB always comes out of the build.
            val ksFile = System.getenv("SARAL_KEYSTORE") ?: "keystore/upload.jks"
            if (file(ksFile).exists()) {
                storeFile = file(ksFile)
                storePassword = System.getenv("SARAL_KEYSTORE_PASS") ?: "saral-upload"
                keyAlias = System.getenv("SARAL_KEY_ALIAS") ?: "saralplayer"
                keyPassword = System.getenv("SARAL_KEY_PASS") ?: "saral-upload"
            } else {
                storeFile = file("../keystore/upload.jks")
                storePassword = "saral-upload"
                keyAlias = "saralplayer"
                keyPassword = "saral-upload"
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { compose = true }
}

dependencies {
    val media3 = "1.5.1"
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.compose.material:material-icons-core")
    implementation("androidx.media3:media3-exoplayer:$media3")
    implementation("androidx.media3:media3-exoplayer-hls:$media3")
    implementation("androidx.media3:media3-ui:$media3")
    implementation("io.coil-kt:coil-compose:2.7.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
}
