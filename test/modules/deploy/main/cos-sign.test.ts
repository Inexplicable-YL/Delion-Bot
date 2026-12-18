import { expect, it } from 'vitest';
import {
  cosAuthorization,
  cosEncode,
  cosSigningParts,
} from '../../../../src/modules/deploy/main/adapters/cos-sign';

const officialExample = {
  method: 'GET',
  pathname: '/exampleobject(腾讯云)',
  query: {
    'response-content-type': 'application/octet-stream',
    'response-cache-control': 'max-age=600',
  },
  headers: {
    Date: 'Thu, 16 May 2019 06:55:53 GMT',
    Host: 'examplebucket-1250000000.cos.ap-beijing.myqcloud.com',
  },
  start: 1557989753,
  end: 1557996953,
};

it('matches the string to sign in the COS request signature documentation', () => {
  const parts = cosSigningParts(officialExample);
  expect(parts.headerList).toBe('date;host');
  expect(parts.paramList).toBe('response-cache-control;response-content-type');
  expect(parts.httpString).toBe(
    'get\n/exampleobject(腾讯云)\nresponse-cache-control=max-age%3D600&response-content-type=application%2Foctet-stream\ndate=Thu%2C%2016%20May%202019%2006%3A55%3A53%20GMT&host=examplebucket-1250000000.cos.ap-beijing.myqcloud.com\n',
  );
  expect(parts.stringToSign).toBe(
    'sha1\n1557989753;1557996953\n54ecfe22f59d3514fdc764b87a32d8133ea611e6\n',
  );
});

it('signs with HMAC-SHA1 of the key time, then of the string to sign', () => {
  expect(
    cosAuthorization({
      ...officialExample,
      secretId: 'FAKE-SECRET-ID',
      secretKey: 'fake-secret-key-for-tests',
    }),
  ).toBe(
    'q-sign-algorithm=sha1&q-ak=FAKE-SECRET-ID&q-sign-time=1557989753;1557996953&q-key-time=1557989753;1557996953&q-header-list=date;host&q-url-param-list=response-cache-control;response-content-type&q-signature=7fb635908eda48f4a4b7ad763f0de3249e5cd753',
  );
});

it('encodes the characters encodeURIComponent leaves alone', () => {
  expect(cosEncode("a!b'c(d)e*f g")).toBe('a%21b%27c%28d%29e%2Af%20g');
});
