import { Request, Response } from "@elements/app";
import { accountsPage } from "../../pages";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html(accountsPage(req));
}
