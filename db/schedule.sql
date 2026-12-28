SELECT t.name AS technician, s.technician_id, s.slot,
       (ARRAY['9–11 AM','11 AM–1 PM','2–4 PM','4–6 PM'])[s.slot+1] AS window,
       v.id, c.name AS customer, c.appliance, c.do_not_call, v.status, v.reason, v.last_response_id
FROM schedule s JOIN technicians t ON t.id = s.technician_id
JOIN visits v ON v.id = s.visit_id JOIN customers c ON c.id = v.customer_id
WHERE s.day = (now() AT TIME ZONE 'Asia/Kolkata')::date + 1
ORDER BY t.id, s.slot;
