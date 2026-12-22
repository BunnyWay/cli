import * as BunnySDK from "https://esm.sh/@bunny.net/edgescript-sdk@0.13.0";

// Runs for what public/ has no file for (a 404 from storage) and for every POST.
BunnySDK.net.http.serve(async (request) => {
  const url = new URL(request.url);
  if (request.method === "POST" && url.pathname === "/sign") {
    const form = await request.formData();
    return Response.json({ signed: form.get("name") ?? "anonymous" });
  }
  return new Response("Not found", { status: 404 });
});
