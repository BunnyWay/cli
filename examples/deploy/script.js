import * as BunnySDK from "https://esm.sh/@bunny.net/edgescript-sdk@0.13.0";
import process from "node:process";

BunnySDK.net.http.serve(() =>
  Response.json({
    service: "shop api",
    assets: process.env.ASSETS_URL,
    database: process.env.DATABASE_URL ? "configured" : "missing",
    stripe: process.env.STRIPE_KEY ? "configured" : "missing",
  }),
);
