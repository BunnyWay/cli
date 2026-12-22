FROM python:{{python}}-slim
ENV PYTHONUNBUFFERED=1
WORKDIR /app
{{install}}
{{#server}}RUN pip install --no-cache-dir {{server}}
COPY . .
ENV PORT={{port}}
EXPOSE {{port}}
CMD {{start}}
