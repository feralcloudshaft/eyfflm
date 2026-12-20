// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
import { Suspense } from "react";

import { OrderbookViewer } from "../../components/OrderbookViewer";

/** Read-only DEX orderbook for held/trusted pairs (issue #48). */
export default function MarketPage() {
  return (
    <Suspense fallback={<p className="text-sm text-dim">Loading orderbook…</p>}>
      <OrderbookViewer />
    </Suspense>
  );
}
