import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support/fakes.dart';

/// MB-6: deciding merges from the phone, with the same server checks as the web.
void main() {
  Future<void> openApproval(WidgetTester tester, FakeAuth auth, FakeApi api) async {
    // A tall screen, so the whole decision page is built at once.
    tester.view.physicalSize = const Size(1080, 4200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(testApp(auth: auth, api: api));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('approval-mr1')));
    await tester.pumpAndSettle();
  }

  List<String?> decisionTokens(FakeApi api) => [
        for (final r in api.requests.where((r) => r.method == 'POST' && r.url.path.contains('merge-requests')))
          r.headers['authorization'],
      ];

  testWidgets('shows gates, the review and the trace before deciding', (tester) async {
    await openApproval(tester, FakeAuth(signedIn: true), FakeApi());
    expect(find.byKey(const Key('approval-title')), findsOneWidget);
    expect(find.text('T-1: Remove items'), findsOneWidget);
    expect(find.textContaining('PR #7 · commit abcdef1'), findsOneWidget);
    // Gates.
    expect(find.text('All gates passed'), findsOneWidget);
    expect(find.text('QA tests (acceptance criteria)'), findsOneWidget);
    expect(find.text('Independent review'), findsWidgets);
    // The latest review.
    expect(find.textContaining('approved with suggestions'), findsOneWidget);
    expect(find.text('Looks right; one naming nit.'), findsOneWidget);
    expect(find.text('Name it better.'), findsOneWidget);
    // The trace.
    expect(find.text('• remove(id) deletes the item'), findsOneWidget);
    expect(find.text('1 run(s) · US\$0.42 spent'), findsOneWidget);
    expect(find.text('merge requested · platform'), findsOneWidget);
  });

  testWidgets('approving asks for multi-factor sign-in, then merges', (tester) async {
    final auth = FakeAuth(signedIn: true);
    final api = FakeApi();
    await openApproval(tester, auth, api);

    await tester.tap(find.byKey(const Key('approve')));
    await tester.pumpAndSettle();
    // The server answered mfa_required: the app explains and asks to continue.
    expect(find.text('Confirm it is you'), findsOneWidget);
    await tester.tap(find.byKey(const Key('mfa-continue')));
    await tester.pumpAndSettle();

    expect(auth.stepUps, 1);
    expect(decisionTokens(api), ['Bearer test-token', 'Bearer mfa-token']);
    expect(api.decisions['mr1'], {'how': 'approve', 'note': ''});
    expect(find.text('Merged T-1.'), findsOneWidget);
    expect(find.byKey(const Key('no-approvals')), findsOneWidget);
  });

  testWidgets('rejecting needs a note, then MFA', (tester) async {
    final auth = FakeAuth(signedIn: true);
    final api = FakeApi();
    await openApproval(tester, auth, api);

    await tester.tap(find.byKey(const Key('reject')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('decision-error')), findsOneWidget);
    expect(decisionTokens(api), isEmpty);

    await tester.enterText(find.byKey(const Key('decision-note')), 'Needs a test for unknown ids.');
    await tester.tap(find.byKey(const Key('reject')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('mfa-continue')));
    await tester.pumpAndSettle();
    expect(api.decisions['mr1'], {'how': 'reject', 'note': 'Needs a test for unknown ids.'});
    expect(find.text('Rejected T-1; the ticket is blocked.'), findsOneWidget);
  });

  testWidgets('cancelling MFA decides nothing', (tester) async {
    final auth = FakeAuth(signedIn: true);
    final api = FakeApi();
    await openApproval(tester, auth, api);
    await tester.tap(find.byKey(const Key('approve')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(auth.stepUps, 0);
    expect(api.pending, contains('mr1'));
    expect(find.byKey(const Key('approve')), findsOneWidget);
  });

  testWidgets('a failed multi-factor sign-in is explained', (tester) async {
    final auth = FakeAuth(signedIn: true)..failStepUp = true;
    final api = FakeApi();
    await openApproval(tester, auth, api);
    await tester.tap(find.byKey(const Key('approve')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('mfa-continue')));
    await tester.pumpAndSettle();
    expect(find.textContaining('Multi-factor sign-in did not complete'), findsOneWidget);
    expect(api.pending, contains('mr1'));
  });

  testWidgets('only organisations where the person can approve are asked', (tester) async {
    final api = FakeApi();
    await tester.pumpWidget(testApp(auth: FakeAuth(signedIn: true), api: api));
    await tester.pumpAndSettle();
    final asked = api.requests.map((r) => r.url.path).where((p) => p.contains('merge-requests'));
    expect(asked, ['/api/v1/orgs/o1/merge-requests']); // o2: viewer
  });

  testWidgets('the inbox opens what each notification is about', (tester) async {
    final api = FakeApi();
    await tester.pumpWidget(testApp(auth: FakeAuth(signedIn: true), api: api));
    await tester.pumpAndSettle();
    expect(find.text('3'), findsOneWidget); // unread badge on the Inbox tab

    await tester.tap(find.byKey(const Key('tab-inbox')));
    await tester.pumpAndSettle();
    expect(find.text('Escalated: T-1: Remove items'), findsOneWidget);

    // An escalation opens the ticket.
    await tester.tap(find.byKey(const Key('notification-n2')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('ticket-title')), findsOneWidget);
    expect(api.readIds, contains('n2'));
    await tester.pageBack();
    await tester.pumpAndSettle();

    // Something the app has no screen for points to the web.
    await tester.tap(find.byKey(const Key('notification-n3')));
    await tester.pumpAndSettle();
    expect(find.text('Open this one on the web.'), findsOneWidget);

    // An approval notification switches to the Approvals tab.
    await tester.tap(find.byKey(const Key('notification-n1')));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(AppBar, 'Approvals'), findsOneWidget);
    expect(api.readIds, containsAll(['n1', 'n2', 'n3']));
  });

  testWidgets('marks everything read', (tester) async {
    final api = FakeApi();
    await tester.pumpWidget(testApp(auth: FakeAuth(signedIn: true), api: api));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('tab-inbox')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('read-all')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('read-all')), findsNothing);
    expect(api.readIds, {'n1', 'n2', 'n3'});
  });
}
