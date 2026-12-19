"""Configuration for LocalPulse 2.0 Ops & MCP Intelligence BFF."""
import os

PORT = int(os.getenv("PORT", "8007"))
BOOKING_DB_URL = os.getenv("BOOKING_DB_URL", "")

PROMETHEUS_URL = os.getenv("PROMETHEUS_URL", "http://prometheus:9090").rstrip("/")
LOKI_URL = os.getenv("LOKI_URL", "http://loki:3100").rstrip("/")
TEMPO_URL = os.getenv("TEMPO_URL", "http://tempo:3200").rstrip("/")
GRAFANA_INTERNAL_URL = os.getenv("GRAFANA_INTERNAL_URL", "http://grafana:3000").rstrip("/")
GRAFANA_PUBLIC_URL = os.getenv("GRAFANA_PUBLIC_URL", "http://localhost:3000").rstrip("/")
MCP_GRAFANA_URL = os.getenv("MCP_GRAFANA_URL", "http://mcp-grafana:8000/mcp").rstrip("/")

BOOKING_SERVICE_URL = os.getenv("BOOKING_SERVICE_URL", "http://booking-service:8001").rstrip("/")
SEAT_SERVICE_URL = os.getenv("SEAT_SERVICE_URL", "http://seat-service:8002").rstrip("/")
PAYMENT_SERVICE_URL = os.getenv("PAYMENT_SERVICE_URL", "http://payment-service:8003").rstrip("/")
NOTIFICATION_SERVICE_URL = os.getenv("NOTIFICATION_SERVICE_URL", "http://notification-service:8004").rstrip("/")
GATEWAY_URL = os.getenv("GATEWAY_URL", "http://mock-gateway:8005").rstrip("/")
FRONTEND_URL = os.getenv("FRONTEND_URL", "http://frontend:8080").rstrip("/")

CHAOS_LAB_ENABLED = os.getenv("CHAOS_LAB_ENABLED", "true").lower() == "true"
