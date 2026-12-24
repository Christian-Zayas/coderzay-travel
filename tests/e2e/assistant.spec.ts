import { expect, test } from '@playwright/test'

test('el dock y los filtros son accesibles', async ({ page }) => {
  await page.route('**/api/map/pois**', (route) => route.fulfill({ json: { ok: true, pois: [] } }))
  await page.goto('/')
  await expect(page.getByRole('complementary', { name: /asistente de navegación/i })).toBeVisible()
  await page.getByRole('button', { name: /lugares en el mapa/i }).click()
  await page.getByRole('button', { name: /farmacias/i }).click()
  await expect(page.getByRole('button', { name: /farmacias/i })).not.toHaveClass(/active/)
})
