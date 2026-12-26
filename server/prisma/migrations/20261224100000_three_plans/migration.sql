-- Three plans: Basic 49, Popular 79 (was Pro 99, adds the social planner), Premium 129.
-- Premium itself is created by ensurePlans() on the next request that lists plans.
UPDATE "plans"
SET "name" = 'Popular',
    "price_paisa" = CASE WHEN "price_paisa" = 9900 THEN 7900 ELSE "price_paisa" END,
    "features" = "features" || '{"socialPlanner": true}'::jsonb
WHERE "code" = 'PRO';
