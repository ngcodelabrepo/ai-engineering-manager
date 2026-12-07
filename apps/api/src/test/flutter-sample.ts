/** MC-2: a tiny Flutter package (one widget, one widget test) for the sandbox tests. */
export const FLUTTER_SAMPLE: Record<string, string> = {
  // As in any Flutter repository: what `flutter test` generates is not committed.
  ".gitignore": ".dart_tool/\nbuild/\npubspec.lock\n",
  "pubspec.yaml": `name: greeting
description: A tiny Flutter package for the AIEM sandbox tests.
publish_to: none
version: 0.0.1
environment:
  sdk: ">=3.5.0 <4.0.0"
  flutter: ">=3.24.0"
dependencies:
  flutter:
    sdk: flutter
dev_dependencies:
  flutter_test:
    sdk: flutter
`,
  "lib/greeting.dart": `import 'package:flutter/widgets.dart';

String greet(String name) => 'Hello, $name!';

class Greeting extends StatelessWidget {
  const Greeting({super.key, required this.name});
  final String name;

  @override
  Widget build(BuildContext context) =>
      Text(greet(name), textDirection: TextDirection.ltr);
}
`,
  "test/greeting_test.dart": `import 'package:flutter_test/flutter_test.dart';
import 'package:greeting/greeting.dart';

void main() {
  test('greets by name', () => expect(greet('Ada'), 'Hello, Ada!'));

  testWidgets('shows the greeting', (tester) async {
    await tester.pumpWidget(const Greeting(name: 'Ada'));
    expect(find.text('Hello, Ada!'), findsOneWidget);
  });
}
`,
};
