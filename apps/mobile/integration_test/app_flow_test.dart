import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

import '../test/support/fakes.dart';

/// The whole app on a real device or emulator (CI: Android emulator), with Auth0 and the API
/// replaced: sign in, approve a merge with multi-factor step-up, browse, sign out.
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('sign in, approve with MFA, browse, sign out on a device', (tester) async {
    final auth = FakeAuth();
    final api = FakeApi();
    await tester.pumpWidget(testApp(auth: auth, api: api));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('sign-in')));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('approval-mr1')));
    await tester.pumpAndSettle();
    expect(find.text('All gates passed'), findsOneWidget);
    // Scroll the page itself: the title it used to drag on scrolls away (and is disposed) once
    // the page is longer than two drags, as it is since the Builds section (MD-5).
    await tester.scrollUntilVisible(
      find.byKey(const Key('approve')),
      300,
      scrollable: find
          .descendant(of: find.byKey(const Key('approval-list')), matching: find.byType(Scrollable))
          .first,
    );
    // Built is not enough on a small screen: bring the whole button into view.
    await tester.ensureVisible(find.byKey(const Key('approve')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('approve')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('mfa-continue')));
    await tester.pumpAndSettle();
    expect(find.text('Merged T-1.'), findsOneWidget);
    expect(auth.stepUps, 1);

    await tester.tap(find.byKey(const Key('tab-orgs')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('org-o2')));
    await tester.pumpAndSettle();
    expect(find.text('No projects yet.'), findsOneWidget);

    await tester.pageBack();
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('sign-out')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('sign-in')), findsOneWidget);
  });
}
