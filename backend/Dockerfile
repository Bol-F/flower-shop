FROM python:3.12-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1
ENV DJANGO_SETTINGS_MODULE=config.settings.production

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

EXPOSE 8000

# Client addresses come from API_THROTTLE_PROXY_COUNT (docs/DEPLOYMENT.md).
# Never add --proxy-headers: Daphne would trust the client-controlled,
# left-most X-Forwarded-For entry, making the Payme allowlist spoofable.
CMD ["daphne", "-b", "0.0.0.0", "-p", "8000", "config.asgi:application"]
