import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:sample_flutter_app/habits.dart';
import 'package:sample_flutter_app/main.dart';

/// The whole app on a device: add a habit through the dialog, then mark it done.
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('add a habit and mark it done', (tester) async {
    await tester.pumpWidget(HabitsApp(habits: Habits()));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('add-habit')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('habit-name')), 'Stretch');
    await tester.tap(find.byKey(const Key('save-habit')));
    await tester.pumpAndSettle();
    expect(find.text('Stretch'), findsOneWidget);

    await tester.tap(find.byKey(const Key('habit-Stretch')));
    await tester.pumpAndSettle();
    expect(find.text('1 day'), findsOneWidget);
  });
}
