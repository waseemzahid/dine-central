import type { Tag, Translations } from '@dine/shared';

/** Shapes the menu API returns (see server/src/lib/menu-shape.ts). Money is integer paisa. */

export interface Category {
  id: string;
  name: string;
  translations?: Translations | null;
  sortOrder: number;
  itemCount: number;
}

export interface Variant {
  id: string;
  name: string;
  pricePaisa: number;
  isDefault: boolean;
  sortOrder: number;
}

export interface MenuItem {
  id: string;
  categoryId: string;
  name: string;
  description: string | null;
  translations?: Translations | null;
  pricePaisa: number;
  imageUrl: string | null;
  taxInclusive: boolean | null;
  isAvailable: boolean;
  sortOrder: number;
  variants: Variant[];
  tags: Tag[];
  modifierGroupIds: string[];
}

export interface Modifier {
  id: string;
  name: string;
  pricePaisa: number;
  isAvailable: boolean;
  sortOrder: number;
}

export interface ModifierGroup {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  modifiers: Modifier[];
  dishCount: number;
}

export interface ComboItem {
  menuItemId: string;
  variantId: string | null;
  quantity: number;
  name: string;
  imageUrl: string | null;
  variantName: string | null;
  ready: boolean;
}

export interface Combo {
  id: string;
  name: string;
  description: string | null;
  pricePaisa: number;
  imageUrl: string | null;
  isAvailable: boolean;
  items: ComboItem[];
}

export interface Settings {
  currencySymbol: string;
  taxLabel: string;
  taxRateBp: number;
  pricesIncludeTax: boolean;
}
