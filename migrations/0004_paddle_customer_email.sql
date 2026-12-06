-- Store the verified buyer email returned by Paddle's Customers API.
-- Used only for transactional license delivery.
ALTER TABLE paddle_orders ADD COLUMN customer_email TEXT;
