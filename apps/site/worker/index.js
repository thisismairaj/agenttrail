// One Worker for the landing page: static files from this folder, plus the sign-up endpoint.
import signup from "./signup.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api/signup") return signup.fetch(request, env, ctx);
    return env.ASSETS.fetch(request);
  },
};
