import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      "/api/v1/events": "http://localhost:8002",
      "/api/v1/seats": "http://localhost:8002",
      "/api/v1/notifications": "http://localhost:8004",
      "/api/v1/bookings": "http://localhost:8001",
      "/api/ops": "http://localhost:8007",
    },
  },
});
