import { test, equal } from "@elements/app";
import { probe } from "./index";

test("probe", () => {
  equal(probe(), 8);
});
