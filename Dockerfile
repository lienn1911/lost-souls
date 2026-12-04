FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY server.py google_docs_source.py app.js index.html styles.css landing.css dashboard.css ./
COPY threadline-butler.png threadline-dashboard-art.jpg threadline-dashboard-art.png threadline-postal-art.png threadline-steps-blue.webp ./
COPY artwork/ ./artwork/
ENV HOST=0.0.0.0
ENV PORT=8000
EXPOSE 8000
CMD ["python", "server.py"]
