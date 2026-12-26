import 'package:flutter_test/flutter_test.dart';
import 'package:sample_cart/cart.dart';
import 'package:sample_cart/main.dart';

void main() {
  testWidgets('the home screen adds an apple to the cart', (tester) async {
    await tester.pumpWidget(CartApp(cart: Cart()));
    expect(find.text('0 items · 0.00'), findsOneWidget);

    await tester.tap(find.text('Add an apple'));
    await tester.pump();
    expect(find.text('1 items · 0.50'), findsOneWidget);
  });
}
