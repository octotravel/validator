import { IRequest } from 'itty-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import {
  DestinationPolicy,
  LookupAll,
} from '../../../../common/validation/supplier/services/validation/api/DestinationGuard';
import { ValidationController } from '../../../../common/validation/supplier/services/validation/Controller';
import { JsonResponseFactory } from '../../../http/json/JsonResponseFactory';
import { BodyParser } from '../../../util/BodyParser';
import { ValidateHandler } from '../ValidateHandler';

const publicLookup: LookupAll = async () => [{ address: '93.184.216.34', family: 4 }];
const privateLookup: LookupAll = async () => [{ address: '10.0.0.1', family: 4 }];

const request = {} as IRequest;

const createHandler = (
  lookup: LookupAll,
): { handler: ValidateHandler; validatorController: ReturnType<typeof mock<ValidationController>> } => {
  const validatorController = mock<ValidationController>();
  validatorController.validate.mockResolvedValue([]);
  const policy: DestinationPolicy = { allowPrivate: false, lookup };
  const handler = new ValidateHandler(new JsonResponseFactory(), validatorController, policy);
  return { handler, validatorController };
};

const stubBody = (endpoint: string, headers: Record<string, string>): void => {
  vi.spyOn(BodyParser, 'parseBody').mockResolvedValue({ backend: { endpoint, headers } });
};

describe('ValidateHandler', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it.each<{ endpoint: string; headers: Record<string, string>; lookup: LookupAll }>([
    { endpoint: 'http://localhost:13000', headers: {}, lookup: publicLookup },
    {
      endpoint: 'https://169.254.169.254/computeMetadata/v1/?x=',
      headers: { 'Metadata-Flavor': 'Google' },
      lookup: publicLookup,
    },
    { endpoint: 'https://api.supplier.example/octo#', headers: {}, lookup: publicLookup },
    { endpoint: 'https://api.supplier.example/octo', headers: { 'Metadata-Flavor': 'Google' }, lookup: publicLookup },
    { endpoint: 'https://rebind.example/octo', headers: {}, lookup: privateLookup },
  ])('answers 400 without validating for $endpoint', async ({ endpoint, headers, lookup }) => {
    const { handler, validatorController } = createHandler(lookup);
    stubBody(endpoint, headers);

    const response = await handler.handleRequest(request);

    expect(response.status).toBe(400);
    expect(validatorController.validate).not.toHaveBeenCalled();
    const body = await response.json();
    expect(body.error).toBe('BAD_REQUEST');
    expect(JSON.stringify(body)).not.toContain('10.0.0.1');
  });

  it('validates a public https endpoint', async () => {
    const { handler, validatorController } = createHandler(publicLookup);
    stubBody('https://api.supplier.example/octo', { Authorization: 'Bearer x' });

    const response = await handler.handleRequest(request);

    expect(response.status).toBe(200);
    expect(validatorController.validate).toHaveBeenCalledTimes(1);
  });
});
