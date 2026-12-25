# orders and stock

Two small apps that work together. Someone places an order in `orders`; `stock` hears of it, takes
the items from its shelf, and tells `orders` that the order is ready. Nobody clicks anything in
between.

- `orders/bridges/orders.bridge.ts`: what Orders opens to the other apps, an event
  (`order-placed`) and an operation they may call by themselves (`mark-ready`).
- `stock/bridges/orders.consume.ts`: what Stock uses of it, with its own copy of the contracts.
- `stock/modules/stock/triggers/reserve-order.trigger.ts`: what Stock does when an order is placed.

The guide is [docs/bridges.md](../../docs/bridges.md). `stackforge serve examples/orders
examples/stock` runs them together.
