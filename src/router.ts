import { Router } from "@elements/app";
import account from "./pages/account";
import accounts from "./pages/accounts";
import reconcile from "./pages/reconcile";
import statement from "./pages/statement";

/**
 * The bank feeds' pages. The app mounts it at the path it passed to
 * configure:
 *
 *   app.route("/bank/*", bankFeedsRouter);
 *
 * @server
 */
export const router: Router = new Router();

router.route("/", accounts);
router.route("/accounts/:id", account);
router.route("/reconcile", reconcile);
router.route("/reconcile/:statementId", statement);
