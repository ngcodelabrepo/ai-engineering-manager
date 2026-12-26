import 'package:url_launcher/url_launcher.dart';

/// Opens a link outside the app (the browser, which downloads an APK and offers to install it).
abstract class UrlOpener {
  Future<bool> open(String url);
}

class LauncherUrlOpener implements UrlOpener {
  const LauncherUrlOpener();

  @override
  Future<bool> open(String url) => launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
}
