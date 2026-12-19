-- Enforce a single active device per account and prevent one device from
-- being actively bound to multiple email accounts. Historical transferred
-- device rows remain available for audit and self-service recovery.
CREATE UNIQUE INDEX IF NOT EXISTS idx_account_devices_one_bound_per_user
  ON account_devices(user_id) WHERE binding_status = 'bound';

CREATE UNIQUE INDEX IF NOT EXISTS idx_account_devices_one_account_per_device
  ON account_devices(device_hash) WHERE binding_status = 'bound';
