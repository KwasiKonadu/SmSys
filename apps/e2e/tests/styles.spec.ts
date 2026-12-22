import { expect, test } from '@playwright/test';
import { signInAsAdmin } from './support';

test('the stylesheet is applied on the public and signed-in screens', async ({ page }) => {
  await page.goto('/login');
  const button = page.getByRole('button', { name: 'Sign in' });
  // Unstyled, a button is flat grey; styled, it carries the brand's blue gradient.
  await expect(button).toHaveCSS('background-image', /linear-gradient/);
  await expect(page.getByLabel('Email')).toHaveCSS('border-top-width', '1px');
  await expect(page.locator('body')).toHaveCSS('font-family', /Ubuntu/);

  await signInAsAdmin(page);
  await page.goto('/platform');
  await expect(page.getByRole('heading', { name: 'Schools', level: 1 })).toHaveCSS('font-weight', '600');
  await expect(page.getByRole('navigation', { name: 'Platform' })).toHaveCSS('display', 'flex');
});
