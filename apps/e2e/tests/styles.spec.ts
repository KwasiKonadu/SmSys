import { expect, test } from '@playwright/test';
import { signInAsAdmin } from './support';

test('the stylesheet is applied on the public and signed-in screens', async ({ page }) => {
  await page.goto('/login');
  const button = page.getByRole('button', { name: 'Sign in' });
  // Unstyled, a button is the browser's grey; styled, it is the dark primary colour.
  await expect(button).toHaveCSS('background-color', 'rgb(23, 23, 23)');
  await expect(page.getByLabel('Email')).toHaveCSS('border-top-width', '1px');
  await expect(page.locator('body')).toHaveCSS('font-family', /Arial/);

  await signInAsAdmin(page);
  await page.goto('/platform');
  await expect(page.getByRole('heading', { name: 'Schools', level: 1 })).toHaveCSS('font-weight', '600');
  await expect(page.getByRole('navigation', { name: 'Platform' })).toHaveCSS('display', 'flex');
});
