import { chromium } from 'playwright';

(async () => {
    console.log('🔍 Inspeccionando estructura de la página...');
    const browser = await chromium.launch({ headless: false });
    const page = await browser.newPage();

    await page.goto('https://booking.viajarlh.com/es/tour', { waitUntil: 'networkidle' });

    // Esperar un poco para que cargue todo
    await page.waitForTimeout(3000);

    // Tomar captura de pantalla
    await page.screenshot({ path: 'page-screenshot.png', fullPage: true });
    console.log('📸 Captura guardada: page-screenshot.png');

    // Analizar estructura de las cards reales
    const analysis = await page.evaluate(() => {
        // Buscar diferentes posibles contenedores
        const selectors = [
            '.tour-item',
            '.tour-card',
            '[data-tour]',
            '[class*="tour-"]',
            '.col-md-4',
            '.col-lg-3',
            '.col-sm-6',
            'article',
            '[itemtype*="Product"]'
        ];

        const results = {};

        selectors.forEach(selector => {
            const elements = document.querySelectorAll(selector);
            if (elements.length > 0) {
                results[selector] = {
                    count: elements.length,
                    sample: elements[0]?.outerHTML?.substring(0, 500)
                };
            }
        });

        // Buscar todos los enlaces que contengan "/tour/" y no sean de navegación
        const tourLinks = Array.from(document.querySelectorAll('a[href*="/tour/"]'))
            .filter(link => {
                const href = link.getAttribute('href');
                return href &&
                       !href.includes('/explorer/') &&
                       !href.includes('/page/') &&
                       !href.includes('/order/');
            });

        results['tour_links'] = {
            count: tourLinks.length,
            samples: tourLinks.slice(0, 3).map(link => ({
                href: link.href,
                text: link.textContent?.trim().substring(0, 100),
                parent: link.parentElement?.className,
                grandparent: link.parentElement?.parentElement?.className
            }))
        };

        return results;
    });

    console.log('\n📊 Análisis de selectores:');
    console.log(JSON.stringify(analysis, null, 2));

    // Guardar análisis a archivo
    await page.evaluate(() => {
        const allElements = document.querySelectorAll('*');
        const classCount = {};

        allElements.forEach(el => {
            const classes = el.className;
            if (typeof classes === 'string' && classes) {
                classes.split(' ').forEach(cls => {
                    if (cls) {
                        classCount[cls] = (classCount[cls] || 0) + 1;
                    }
                });
            }
        });

        // Top 50 clases más usadas
        const topClasses = Object.entries(classCount)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 50);

        console.log('\n🎯 Top 50 clases más comunes:');
        topClasses.forEach(([cls, count]) => {
            console.log(`  ${cls}: ${count}`);
        });
    });

    console.log('\n⏸️  Navegador abierto - presiona Ctrl+C para cerrar');
    console.log('💡 Inspecciona manualmente la página para encontrar el selector correcto');

    // Mantener abierto para inspección manual
    // await browser.close();
})();
