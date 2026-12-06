import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support/fakes.dart';

void main() {
  testWidgets('signs in, browses organisations and projects, and signs out', (tester) async {
    final auth = FakeAuth();
    final api = FakeApi();
    await tester.pumpWidget(testApp(auth: auth, api: api));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('sign-in')), findsOneWidget);
    expect(api.requests, isEmpty);

    await tester.tap(find.byKey(const Key('sign-in')));
    await tester.pumpAndSettle();
    expect(auth.signIns, 1);
    // Home opens on what needs the person: approvals.
    expect(find.widgetWithText(AppBar, 'Approvals'), findsOneWidget);
    expect(find.byKey(const Key('approval-mr1')), findsOneWidget);

    await tester.tap(find.byKey(const Key('tab-orgs')));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(AppBar, 'Organisations'), findsOneWidget);
    expect(find.byKey(const Key('org-o1')), findsOneWidget);
    expect(find.byKey(const Key('org-o2')), findsOneWidget);

    await tester.tap(find.byKey(const Key('org-o1')));
    await tester.pumpAndSettle();
    expect(find.text('Shop'), findsOneWidget);
    expect(find.text('Blog'), findsOneWidget);
    expect(find.widgetWithText(AppBar, 'Acme'), findsOneWidget);

    await tester.pageBack();
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('sign-out')));
    await tester.pumpAndSettle();
    expect(auth.signOuts, 1);
    expect(find.byKey(const Key('sign-in')), findsOneWidget);
  });

  testWidgets('a stored session opens straight on the home screen', (tester) async {
    await tester.pumpWidget(testApp(auth: FakeAuth(signedIn: true), api: FakeApi()));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('sign-in')), findsNothing);
    expect(find.byKey(const Key('approval-mr1')), findsOneWidget);
  });

  testWidgets('says when sign-in did not complete, and lets the person retry', (tester) async {
    final auth = FakeAuth(failSignIn: true);
    await tester.pumpWidget(testApp(auth: auth, api: FakeApi()));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('sign-in')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('sign-in-error')), findsOneWidget);
    auth.failSignIn = false;
    await tester.tap(find.byKey(const Key('sign-in')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('approval-mr1')), findsOneWidget);
  });

  testWidgets('an ended session leads back to sign-in', (tester) async {
    final auth = FakeAuth(signedIn: true);
    final api = FakeApi()..failWith = 401;
    await tester.pumpWidget(testApp(auth: auth, api: api));
    await tester.pumpAndSettle();
    expect(find.text('Your session has ended.'), findsOneWidget);
    await tester.tap(find.text('Sign in again'));
    await tester.pumpAndSettle();
    expect(auth.signOuts, 1);
    expect(find.byKey(const Key('sign-in')), findsOneWidget);
  });

  testWidgets('other API errors can be retried', (tester) async {
    final api = FakeApi()..failWith = 500;
    await tester.pumpWidget(testApp(auth: FakeAuth(signedIn: true), api: api));
    await tester.pumpAndSettle();
    // Each tab shows the error; retry from the Approvals tab.
    expect(find.text('Refused by the test.'), findsWidgets);
    api.failWith = null;
    await tester.tap(find.text('Try again').first);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('approval-mr1')), findsOneWidget);
  });
}
