/**
 * Expo Config Plugin: withWingmanAudio
 * 
 * Registers the WingmanAudioModule native package in MainApplication.
 * This runs during `expo prebuild` and patches the Android build files.
 */
const {
  withMainApplication,
  withAndroidManifest,
} = require('expo/config-plugins');

function withWingmanAudio(config) {
  // Step 1: Add RECORD_AUDIO permission to AndroidManifest
  config = withAndroidManifest(config, (config) => {
    const manifest = config.modResults.manifest;
    
    // Ensure uses-permission array exists
    if (!manifest['uses-permission']) {
      manifest['uses-permission'] = [];
    }
    
    // Add RECORD_AUDIO if not already present
    const hasRecordAudio = manifest['uses-permission'].some(
      (p) => p.$?.['android:name'] === 'android.permission.RECORD_AUDIO'
    );
    if (!hasRecordAudio) {
      manifest['uses-permission'].push({
        $: { 'android:name': 'android.permission.RECORD_AUDIO' },
      });
    }

    return config;
  });

  // Step 2: Register WingmanPackage in MainApplication
  config = withMainApplication(config, (config) => {
    const contents = config.modResults.contents;
    
    // Add import if not present
    if (!contents.includes('import io.dappily.wingman.WingmanPackage')) {
      config.modResults.contents = contents.replace(
        /import android\.app\.Application/,
        'import android.app.Application\nimport io.dappily.wingman.WingmanPackage'
      );
    }
    
    // Add package to getPackages list
    // Expo's MainApplication uses PackageList — we need to add our package
    if (!contents.includes('WingmanPackage()')) {
      config.modResults.contents = config.modResults.contents.replace(
        /override val reactNativeHost: ReactNativeHost =/,
        `// Wingman native modules
    private val wingmanPackage = WingmanPackage()
    
    override val reactNativeHost: ReactNativeHost =`
      );
      
      // Add to packages list — Expo generates a PackageList().packages call
      // We need to append our package after it
      config.modResults.contents = config.modResults.contents.replace(
        /PackageList\(this\)\.packages/,
        'PackageList(this).packages.apply { add(wingmanPackage) }'
      );
    }

    return config;
  });

  return config;
}

module.exports = withWingmanAudio;
