import 'package:flutter_test/flutter_test.dart';
import 'package:sample_cart/cart.dart';

void main() {
  test('adding the same product raises its quantity', () {
    final cart = Cart()
      ..add(const CartItem(id: 'a', name: 'Apple', unitPriceCents: 50))
      ..add(const CartItem(id: 'a', name: 'Apple', unitPriceCents: 50, quantity: 2));
    expect(cart.items, hasLength(1));
    expect(cart.items.single.quantity, 3);
    expect(cart.totalCents, 150);
  });

  testWidgets('the summary shows the count and total', (tester) async {
    final cart = Cart()..add(const CartItem(id: 'b', name: 'Bread', unitPriceCents: 250));
    await tester.pumpWidget(CartSummary(cart: cart));
    expect(find.text('1 items · 2.50'), findsOneWidget);

    cart.add(const CartItem(id: 'b', name: 'Bread', unitPriceCents: 250));
    await tester.pump();
    expect(find.text('2 items · 5.00'), findsOneWidget);
  });
}
