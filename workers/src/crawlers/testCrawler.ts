
import { PlaywrightCrawler } from 'crawlee';

async function main() {
    const crawler = new PlaywrightCrawler({
        maxRequestsPerCrawl: 1,


        async requestHandler({ page, request, log }) {
            log.info(`Visiting: ${request.url}`);

            const title = await page.title();

            const quotes = await page.locator('.quote').evaluateAll((elements) =>
                elements.map((element) => ({
                    text: element.querySelector('.text')?.textContent?.trim() ?? '',
                    author: element.querySelector('.author')?.textContent?.trim() ?? '',
                    tags: Array.from(element.querySelectorAll('.tag'))
                        .map((tag) => tag.textContent?.trim() ?? '')
                        .filter(Boolean),
                }))
            );

            const result = {
                url: request.url,
                title,
                totalQuotes: quotes.length,
                quotes,
                collectedAt: new Date().toISOString(),
            };

            console.log('\nStructured Data:');
            console.log(JSON.stringify(result, null, 2));
        },

    });

    await crawler.run(['https://quotes.toscrape.com/']);
}

main().catch((error) => {
    console.error('Crawler failed:', error);
    process.exitCode = 1;
});
