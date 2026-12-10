-- НЕОБОВ'ЯЗКОВО. Зміна в CRM: забирає в анонімних відвідувачів (без входу) право викликати функції схеми public.
-- Користувачі, що ввійшли (authenticated), і сервер (service_role) зберігають доступ. Тригери працюють як раніше.
begin;
revoke execute on all functions in schema public from public, anon;
grant  execute on all functions in schema public to authenticated, service_role;
alter default privileges in schema public revoke execute on functions from public, anon;
alter default privileges in schema public grant  execute on functions to authenticated, service_role;
commit;

-- ВІДКАТ (якщо щось у CRM перестане працювати без входу):
-- grant execute on all functions in schema public to anon;
-- alter default privileges in schema public grant execute on functions to anon;
