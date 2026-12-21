FROM dunglas/frankenphp:1-php{{php}}
{{#composer}}RUN install-php-extensions bcmath intl opcache pcntl pdo_mysql pdo_pgsql zip
{{#composer}}COPY --from=composer:2 /usr/bin/composer /usr/bin/composer
WORKDIR /app
COPY . .
ENV {{env}}SERVER_NAME=:{{port}}{{root}}
{{#composer}}RUN composer install --no-dev --optimize-autoloader --no-interaction
EXPOSE {{port}}
