-- Whether the car can be displayed while it is repaired is now said by the repairman in his report, not chosen by the Approver (owner, 2 Dec 2026).
-- He may forget it: then it is Unstated (null), and the car is treated as off display until someone states it.
alter table public.car_repairs alter column can_display drop not null;
alter table public.car_repairs alter column can_display drop default;
