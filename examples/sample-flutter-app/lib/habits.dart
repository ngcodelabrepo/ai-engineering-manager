import 'package:flutter/foundation.dart';

/// A habit and whether it was done today.
@immutable
class Habit {
  const Habit({required this.name, this.doneToday = false, this.streak = 0});

  final String name;
  final bool doneToday;

  /// Days in a row the habit was done, counting today when it is done.
  final int streak;

  Habit toggled() => doneToday
      ? Habit(name: name, streak: streak > 0 ? streak - 1 : 0)
      : Habit(name: name, doneToday: true, streak: streak + 1);
}

/// The day's habits. Names are trimmed and unique (ignoring case).
class Habits extends ChangeNotifier {
  Habits([List<Habit> initial = const []]) : _items = List.of(initial);

  final List<Habit> _items;

  List<Habit> get items => List.unmodifiable(_items);

  int get doneCount => _items.where((h) => h.doneToday).length;

  /// Adds a habit; false when the name is empty or already used.
  bool add(String name) {
    final trimmed = name.trim();
    if (trimmed.isEmpty) return false;
    if (_items.any((h) => h.name.toLowerCase() == trimmed.toLowerCase())) return false;
    _items.add(Habit(name: trimmed));
    notifyListeners();
    return true;
  }

  void toggle(String name) {
    final i = _items.indexWhere((h) => h.name == name);
    if (i < 0) return;
    _items[i] = _items[i].toggled();
    notifyListeners();
  }
}
