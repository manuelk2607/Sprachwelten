export function withRequestLocale(request: Request) {
  const url = new URL(request.url),
    headers = new Headers(request.headers);
  const locale =
    url.pathname === "/en" ||
    url.pathname.startsWith("/en/") ||
    ((["/", "/me", "/profile", "/admin", "/worlds-migration"].includes(url.pathname) ||
      /^\/room\/[A-Z0-9]{6}$/.test(url.pathname)) && url.searchParams.get("lang") === "en")
      ? "en"
      : "de";
  headers.set("x-sprachwelten-locale", locale);
  return new Request(request, { headers });
}
