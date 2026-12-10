FROM php:8.2-apache

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && docker-php-ext-install pdo pdo_mysql \
    && a2enmod headers

WORKDIR /var/www/html

COPY . /var/www/html/

RUN mkdir -p /var/www/html/logs /var/www/html/uploads \
    && chown -R www-data:www-data /var/www/html/logs /var/www/html/uploads

EXPOSE 80

CMD ["sh", "-c", "PORT_NUM=${PORT:-80}; sed -i \"s/:80/:$PORT_NUM/g\" /etc/apache2/sites-available/000-default.conf && sed -i \"s/Listen 80/Listen $PORT_NUM/g\" /etc/apache2/ports.conf && exec apache2-foreground"]
