import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support/fakes.dart';

/// MD-5: a run's builds on the phone, and the APK download on Android.
void main() {
  Future<void> openApproval(WidgetTester tester, Widget app) async {
    tester.view.physicalSize = const Size(1080, 5200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(app);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('approval-mr1')));
    await tester.pumpAndSettle();
  }

  testWidgets('lists the APK with its size, checksum and expiry, and CI artifacts', (tester) async {
    await openApproval(tester, testApp(auth: FakeAuth(signedIn: true), api: FakeApi()));
    expect(find.text('Builds'), findsOneWidget);
    expect(find.text('app-debug.apk'), findsOneWidget);
    expect(find.textContaining('70.0 MB · abcdef1 · SHA-256 f00dcafe0123…'), findsOneWidget);
    expect(find.textContaining('Kept until 2099-01-0'), findsOneWidget);
    expect(find.text('ios-unsigned-abcdef1'), findsOneWidget);
    expect(find.textContaining('CI · 20.0 MB · SHA-256 0123456789ab…'), findsOneWidget);
  });

  testWidgets('on Android, downloads through a fresh short-lived link', (tester) async {
    final api = FakeApi();
    final opener = FakeOpener();
    await openApproval(
      tester,
      testApp(auth: FakeAuth(signedIn: true), api: api, opener: opener),
    );
    await tester.tap(find.byKey(const Key('download-b1')));
    await tester.pumpAndSettle();
    // Asked for at tap time, with the person's token: the server checks access.
    final ask = api.requests.lastWhere((r) => r.url.path.endsWith('/builds/b1/download'));
    expect(ask.headers['authorization'], 'Bearer test-token');
    expect(opener.opened, ['https://storage.test/app-debug.apk?sig=short-lived']);
  });

  testWidgets('elsewhere, says APKs install on Android', (tester) async {
    final opener = FakeOpener();
    await openApproval(
      tester,
      testApp(auth: FakeAuth(signedIn: true), api: FakeApi(), opener: opener, android: false),
    );
    expect(find.byKey(const Key('download-b1')), findsNothing);
    expect(find.byKey(const Key('android-only')), findsOneWidget);
    expect(opener.opened, isEmpty);
  });

  testWidgets('an expired build has no download', (tester) async {
    final api = FakeApi()..buildExpired = true;
    await openApproval(tester, testApp(auth: FakeAuth(signedIn: true), api: api));
    expect(find.textContaining('Expired'), findsOneWidget);
    expect(find.byKey(const Key('download-b1')), findsNothing);
  });
}
