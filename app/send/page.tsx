// 📡 Signals → https://194-242-56-10.sslip.io/m/gh
import { SendForm } from "../../components/SendForm";

/**
 * Send page: transfer XLM or trusted custom assets via the resumable
 * send-draft state machine (`editing -> reviewing -> submitting -> confirmed/failed`).
 */
export default function SendPage() {
  return <SendForm />;
}
