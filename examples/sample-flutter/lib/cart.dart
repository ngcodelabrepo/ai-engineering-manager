import 'package:flutter/widgets.dart';

/// One line in the cart: a product, its unit price in cents and a quantity.
@immutable
class CartItem {
  const CartItem({
    required this.id,
    required this.name,
    required this.unitPriceCents,
    this.quantity = 1,
  });

  final String id;
  final String name;
  final int unitPriceCents;
  final int quantity;

  int get totalCents => unitPriceCents * quantity;

  CartItem copyWith({int? quantity}) => CartItem(
        id: id,
        name: name,
        unitPriceCents: unitPriceCents,
        quantity: quantity ?? this.quantity,
      );
}

/// An in-memory shopping cart. Adding an item that is already in the cart raises its quantity.
class Cart extends ChangeNotifier {
  final List<CartItem> _items = [];

  List<CartItem> get items => List.unmodifiable(_items);

  int get totalCents => _items.fold(0, (sum, item) => sum + item.totalCents);

  void add(CartItem item) {
    final index = _items.indexWhere((i) => i.id == item.id);
    if (index == -1) {
      _items.add(item);
    } else {
      _items[index] = _items[index].copyWith(quantity: _items[index].quantity + item.quantity);
    }
    notifyListeners();
  }
}

/// Shows the number of items and the total of a cart.
class CartSummary extends StatelessWidget {
  const CartSummary({super.key, required this.cart});

  final Cart cart;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: cart,
      builder: (context, _) {
        final count = cart.items.fold(0, (sum, item) => sum + item.quantity);
        return Text(
          '$count items · ${formatCents(cart.totalCents)}',
          textDirection: TextDirection.ltr,
        );
      },
    );
  }
}

/// 1234 -> "12.34".
String formatCents(int cents) {
  final whole = cents ~/ 100;
  final rest = (cents % 100).toString().padLeft(2, '0');
  return '$whole.$rest';
}
