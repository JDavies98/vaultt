plugins { id("com.android.application"); id("org.jetbrains.kotlin.android") }
android {
    namespace = "tv.vaultt"; compileSdk = 36
    defaultConfig { applicationId = "tv.vaultt.firetv"; minSdk = 23; targetSdk = 34; versionCode = 2; versionName = "1.0.1" }
    signingConfigs { create("rel") { val k = rootProject.file("keys/vaultt.jks"); if (k.exists()) { storeFile = k; storePassword = rootProject.file("keys/pass.txt").readText().trim(); keyAlias = "vaultt"; keyPassword = storePassword } } }
    buildTypes {
        debug { ndk { abiFilters += listOf("x86", "armeabi-v7a") } }
        release { isMinifyEnabled = true; isShrinkResources = true; proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "rules.pro"); signingConfig = signingConfigs.getByName("rel"); ndk { abiFilters += if (project.hasProperty("emu")) listOf("x86") else listOf("armeabi-v7a", "arm64-v8a", "x86", "x86_64") } }
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { buildConfig = true }
    packaging { resources.excludes += "META-INF/**"; jniLibs.useLegacyPackaging = true }
    lint { checkReleaseBuilds = false; abortOnError = false }
}
dependencies {
    val m3 = "1.9.0"
    implementation("androidx.media3:media3-exoplayer:$m3"); implementation("androidx.media3:media3-exoplayer-hls:$m3"); implementation("androidx.media3:media3-datasource-okhttp:$m3"); implementation("androidx.media3:media3-ui:$m3")
    implementation("org.jellyfin.media3:media3-ffmpeg-decoder:$m3+1")
    implementation("androidx.leanback:leanback:1.0.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("io.coil-kt:coil:2.7.0"); implementation("io.coil-kt:coil-svg:2.7.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
}
