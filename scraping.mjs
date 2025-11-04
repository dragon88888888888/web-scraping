//
import { chromium } from 'playwright';

(async () => {
    // Configuración inicial del navegador
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();

    // URL de Amazon que se ve en la captura
    await page.goto(
        'https://www.amazon.es/s?k=playstation+5&__mk_es_ES=%C3%85M%C3%85%C5%BD%C3%95%C3%91&crid=DES9B57GJ57S&sprefix=playstation+%2Caps%2C&ref=nb_sb_noss_2'
    );

    //
    const products = await page.$$eval('.s-card-container', (results) => {
        // .map() para iterar sobre cada "resultado" (cada tarjeta de producto)
        return results.map((el) => {
            // Extraer el título
            const title = el.querySelector('h2')?.innerText;

            // Si no hay título, se descarta
            if (!title) return null;

            // Extraer la imagen
            const image = el.querySelector('img').getAttribute('src');

            // Extraer el precio
            const price = el.querySelector('.a-price .a-offscreen')?.innerText;

            // Extraer el enlace
            const link = el.querySelector('.a-link-normal').getAttribute('href');

            // Devolver el objeto con los datos
            return { title, image, price, link };
        });
    });

    // Imprimir los resultados
    console.log(products);

    // Cerrar el navegador
    await browser.close();
})();