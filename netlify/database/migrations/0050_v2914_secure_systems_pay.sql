-- Cupel 2.9.14: Secure systems pays $100 per accepted task (0049 set $120 before the offer opened). A pay Cupel set itself stays.
alter table app.task_settings alter column secure_pay_cents set default 10000;
update app.task_settings set secure_pay_cents = 10000 where id and secure_pay_cents = 12000;
