import 'package:material_ui/material_ui.dart';

import 'cart.dart';

void main() => runApp(CartApp(cart: Cart()));

/// The sample app: a home screen with the cart summary and a button that adds a product.
class CartApp extends StatelessWidget {
  const CartApp({super.key, required this.cart});

  final Cart cart;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Sample cart',
      home: CartHome(cart: cart),
    );
  }
}

class CartHome extends StatelessWidget {
  const CartHome({super.key, required this.cart});

  final Cart cart;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Shop')),
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            CartSummary(cart: cart),
            const SizedBox(height: 16),
            FilledButton(
              onPressed: () => cart.add(
                const CartItem(id: 'apple', name: 'Apple', unitPriceCents: 50),
              ),
              child: const Text('Add an apple'),
            ),
          ],
        ),
      ),
    );
  }
}
