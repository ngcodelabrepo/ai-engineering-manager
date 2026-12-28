import 'package:material_ui/material_ui.dart';

import 'habits.dart';

void main() => runApp(HabitsApp(habits: Habits()));

/// A small habit tracker: today's habits, tap to mark one done, + to add one.
class HabitsApp extends StatelessWidget {
  const HabitsApp({super.key, required this.habits});

  final Habits habits;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Habits',
      theme: ThemeData(colorSchemeSeed: Colors.teal),
      home: HabitsScreen(habits: habits),
    );
  }
}

class HabitsScreen extends StatelessWidget {
  const HabitsScreen({super.key, required this.habits});

  final Habits habits;

  Future<void> _add(BuildContext context) async {
    final name = await showDialog<String>(
      context: context,
      builder: (context) => const _AddHabitDialog(),
    );
    if (name != null) habits.add(name);
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: habits,
      builder: (context, _) {
        final items = habits.items;
        return Scaffold(
          appBar: AppBar(title: const Text('Today')),
          body: items.isEmpty
              ? const Center(child: Text('No habits yet. Tap + to add one.'))
              : ListView(
                  children: [
                    for (final h in items)
                      CheckboxListTile(
                        key: Key('habit-${h.name}'),
                        title: Text(h.name),
                        subtitle: Text(h.streak == 1 ? '1 day' : '${h.streak} days'),
                        value: h.doneToday,
                        onChanged: (_) => habits.toggle(h.name),
                      ),
                  ],
                ),
          floatingActionButton: FloatingActionButton(
            key: const Key('add-habit'),
            tooltip: 'Add a habit',
            onPressed: () => _add(context),
            child: const Icon(Icons.add),
          ),
        );
      },
    );
  }
}

class _AddHabitDialog extends StatefulWidget {
  const _AddHabitDialog();

  @override
  State<_AddHabitDialog> createState() => _AddHabitDialogState();
}

class _AddHabitDialogState extends State<_AddHabitDialog> {
  final _name = TextEditingController();

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('New habit'),
      content: TextField(
        key: const Key('habit-name'),
        controller: _name,
        autofocus: true,
        decoration: const InputDecoration(labelText: 'Name'),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(
          key: const Key('save-habit'),
          onPressed: () => Navigator.pop(context, _name.text),
          child: const Text('Add'),
        ),
      ],
    );
  }
}
