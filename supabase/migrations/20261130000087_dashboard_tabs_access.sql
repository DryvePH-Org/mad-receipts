-- The Dashboard's three tabs are given and hidden one by one: Dashboard: Buy (dash_buy), Dashboard: Sell (dash_sell) and Dashboard: Payments
-- (dash_payments), instead of one "dashboard" module for all three. Whoever had the whole Dashboard given (or hidden) keeps exactly that:
-- the one grant becomes the three. The app reads an old "dashboard" grant the same way, so it works before and after this runs.
--
-- The list of module names a grant may hold (migration 31) is brought up to date too: the modules added since (Home, Repairs, New cars to price,
-- Add a car, Sale and transfer, Sold information) could not be given or hidden on the Users page. Old names that may still be stored stay allowed.
-- The list is changed FIRST: the old one does not know the three tab names, so it would refuse the grants below. Safe to run twice.

alter table public.profiles drop constraint if exists profiles_module_values_check;
alter table public.profiles add constraint profiles_module_values_check check (
  module_grants <@ array['home', 'dash_buy', 'dash_sell', 'dash_payments', 'activity', 'new', 'deals', 'reminders', 'cars', 'pricing', 'documents', 'register', 'add',
    'repairs', 'soldinfo', 'upload', 'transfer', 'settings', 'users', 'sync', 'dashboard', 'approvals', 'cash']
  and module_denies <@ array['home', 'dash_buy', 'dash_sell', 'dash_payments', 'activity', 'new', 'deals', 'reminders', 'cars', 'pricing', 'documents', 'register', 'add',
    'repairs', 'soldinfo', 'upload', 'transfer', 'settings', 'users', 'sync', 'dashboard', 'approvals', 'cash']
);

update public.profiles
set module_grants = (select array_agg(distinct m) from unnest(array_remove(module_grants, 'dashboard') || array['dash_buy', 'dash_sell', 'dash_payments']) as m)
where 'dashboard' = any (module_grants);

update public.profiles
set module_denies = (select array_agg(distinct m) from unnest(array_remove(module_denies, 'dashboard') || array['dash_buy', 'dash_sell', 'dash_payments']) as m)
where 'dashboard' = any (module_denies);
