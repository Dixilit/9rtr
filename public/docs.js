window.addEventListener("load", () => {
  if (typeof window.SwaggerUIBundle !== "function") return;
  window.SwaggerUIBundle({
    url: "/openapi.json",
    dom_id: "#swagger-ui",
    deepLinking: true,
    persistAuthorization: false,
    tryItOutEnabled: true,
  });
});
