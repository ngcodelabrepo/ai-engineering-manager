import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sample_flutter_app/habits.dart';
import 'package:sample_flutter_app/main.dart';

void main() {
  testWidgets('tapping a habit marks it done', (tester) async {
    await tester.pumpWidget(HabitsApp(habits: Habits([const Habit(name: 'Read')])));
    expect(find.text('0 days'), findsOneWidget);

    await tester.tap(find.byKey(const Key('habit-Read')));
    await tester.pump();
    expect(find.text('1 day'), findsOneWidget);
    final tile = tester.widget<CheckboxListTile>(find.byKey(const Key('habit-Read')));
    expect(tile.value, isTrue);
  });

  testWidgets('shows a hint when there are no habits', (tester) async {
    await tester.pumpWidget(HabitsApp(habits: Habits()));
    expect(find.text('No habits yet. Tap + to add one.'), findsOneWidget);
  });
}
