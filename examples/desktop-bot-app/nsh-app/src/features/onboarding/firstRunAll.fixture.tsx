import brand from "../../../../brand.config.ts";
import "../../../App.tsx";

/**
 * Test entry (#2984): mounts the full app with `brand.firstRun = { bots: "all" }` so `OnboardingScreen.test.tsx`
 * verifies multi-Bot seeding, double-press/retry idempotency, and the optional product account step end to end.
 */
Object.assign(brand, { firstRun: { bots: "all" } });
