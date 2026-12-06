import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

import '../test/support/fakes.dart';

/// The whole app on a real device or emulator (CI: Android emulator), with Auth0 and the API
/// replaced: sign in, organisations, projects, sign out.
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('sign in, browse, sign out on a device', (tester) async {
    final auth = FakeAuth();
    final api = FakeApi();
    await tester.pumpWidget(testApp(auth: auth, api: api));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('sign-in')));
    await tester.pumpAndSettle();
    expect(find.text('Acme'), findsOneWidget);

    await tester.tap(find.byKey(const Key('org-o2')));
    await tester.pumpAndSettle();
    expect(find.text('No projects yet.'), findsOneWidget);

    await tester.pageBack();
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('sign-out')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('sign-in')), findsOneWidget);
    expect(api.requests.map((r) => r.headers['authorization']).toSet(), {'Bearer test-token'});
  });
}
