import { z } from 'zod';

/**
 * Social media planner (Popular and Premium plans). Posts are planned here and published by
 * hand: on the day DineLume reminds the team, copies the caption and opens the app.
 */
export const SOCIAL_PLATFORMS = ['INSTAGRAM', 'FACEBOOK', 'TIKTOK'] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];
export const SOCIAL_PLATFORM_LABEL: Record<SocialPlatform, string> = {
  INSTAGRAM: 'Instagram',
  FACEBOOK: 'Facebook',
  TIKTOK: 'TikTok',
};
/** Where "Open" goes. On a phone with the app installed, the app opens instead. */
export const SOCIAL_PLATFORM_URL: Record<SocialPlatform, string> = {
  INSTAGRAM: 'https://www.instagram.com/',
  FACEBOOK: 'https://www.facebook.com/',
  TIKTOK: 'https://www.tiktok.com/upload',
};

export const SOCIAL_STATUSES = ['DRAFT', 'PLANNED', 'POSTED'] as const;
export type SocialStatus = (typeof SOCIAL_STATUSES)[number];
export const SOCIAL_STATUS_LABEL: Record<SocialStatus, string> = {
  DRAFT: 'Draft',
  PLANNED: 'Planned',
  POSTED: 'Posted',
};

/** Instagram's limit; Facebook allows more, TikTok less, so this is the one to keep to. */
export const CAPTION_MAX = 2200;

export const socialPostSchema = z
  .object({
    platforms: z.array(z.enum(SOCIAL_PLATFORMS)).min(1, 'Pick at least one place to post'),
    caption: z.string().trim().min(1, 'Write a caption').max(CAPTION_MAX),
    imageUrl: z.string().trim().max(1000).nullish(),
    scheduledAt: z.iso.datetime({ offset: true }),
    status: z.enum(SOCIAL_STATUSES).default('PLANNED'),
    menuItemId: z.uuid().nullish(),
  })
  .strict();
export type SocialPostInput = z.infer<typeof socialPostSchema>;
export const updateSocialPostSchema = socialPostSchema.partial().strict();

export const socialRangeSchema = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
});

/** Ready-made captions for a dish, so a post takes seconds. {name} etc. are filled in. */
export function captionIdeas(dish: {
  name: string;
  description?: string | null;
  price?: string | null;
  restaurant: string;
  phone?: string | null;
}): string[] {
  const tag = (s: string) => '#' + s.replace(/[^A-Za-z0-9]/g, '');
  const tags = [tag(dish.name), tag(dish.restaurant), '#foodie', '#eatlocal'].join(' ');
  const about = dish.description ? ` ${dish.description.replace(/\.?$/, '.')}` : '';
  const price = dish.price ? ` Only ${dish.price}.` : '';
  const book = dish.phone ? ` Book a table: ${dish.phone}.` : ' Book your table today.';
  return [
    `Say hello to our ${dish.name}.${about}${price}${book}\n\n${tags}`,
    `Craving something good? ${dish.name} is fresh out of the kitchen at ${dish.restaurant}.${price} See you soon!\n\n${tags}`,
    `This weekend is made for ${dish.name}.${about} Bring your friends and share a table with us.${book}\n\n${tags}`,
    `Tag someone who needs to try our ${dish.name} 👇${price}\n\n${tags}`,
  ];
}
