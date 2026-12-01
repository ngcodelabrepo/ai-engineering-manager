import 'package:aiem_mobile/main.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('shows the app title', (tester) async {
    await tester.pumpWidget(const AiemApp());
    expect(find.text('AI Engineering Manager'), findsOneWidget);
  });
}
