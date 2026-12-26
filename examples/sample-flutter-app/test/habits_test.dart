import 'package:flutter_test/flutter_test.dart';
import 'package:sample_flutter_app/habits.dart';

void main() {
  test('adds trimmed, unique names only', () {
    final habits = Habits();
    expect(habits.add('  Read  '), isTrue);
    expect(habits.add('read'), isFalse);
    expect(habits.add('   '), isFalse);
    expect(habits.items.map((h) => h.name), ['Read']);
  });

  test('toggling marks a habit done and counts its streak', () {
    final habits = Habits([const Habit(name: 'Walk', streak: 2)]);
    habits.toggle('Walk');
    expect(habits.items.single.doneToday, isTrue);
    expect(habits.items.single.streak, 3);
    expect(habits.doneCount, 1);
    habits.toggle('Walk');
    expect(habits.items.single.doneToday, isFalse);
    expect(habits.items.single.streak, 2);
  });
}
