"""Real, opt-in Python SDK smoke checks against the loopback gateway."""
from pathlib import Path
import secrets
from openai import OpenAI, APIStatusError
import httpx

client = OpenAI(
    api_key=Path('.local/dsh.token').read_text().strip(),
    base_url='http://127.0.0.1:18741/v1',
    http_client=httpx.Client(trust_env=False, follow_redirects=False),
    max_retries=0, timeout=50.0,
)
model = 'gpt-6.3-astra'
def expect_error(handler, status, code):
    try:
        handler()
    except APIStatusError as exc:
        assert exc.status_code == status and exc.code == code and exc.request_id
        print('PASS',status,code,exc.param)
        return
    raise AssertionError('unexpected success')

assert model in [m.id for m in client.models.list().data]
print('PASS models')
expect_error(lambda:client.chat.completions.create(model=model,messages=[dict(role='user',content='unused')],reasoning_effort='low',temperature=0),400,'unsupported_parameter')
expect_error(lambda:client.responses.create(model=model,reasoning={'effort':'low'},input='unused',previous_response_id='resp_missing'),400,'previous_response_not_found')
expect_error(lambda:client.with_options(api_key='nonexistent').models.list(),401,'invalid_api_key')
value=secrets.token_hex(4)
args=dict(model=model,max_output_tokens=100,reasoning={'effort':'low'})
with client.responses.stream(**args,input='Repeat exactly '+value) as stream:
    r=stream.get_final_response()
    assert r.output_text.strip()==value and r.status=='completed'
    print('PASS Responses stream',r.usage.input_tokens,r.usage.output_tokens)
out=client.chat.completions.create(model=model,messages=[dict(role='user',content='Return only '+value)],reasoning_effort='low',max_completion_tokens=100,stream=True,stream_options={'include_usage':True})
frames=list(out)
assert ''.join(x.choices[0].delta.content or '' for x in frames if x.choices).strip()==value
assert frames[-2].choices[0].finish_reason=='stop' and frames[-1].usage
print('PASS Chat stream', frames[-1].usage.prompt_tokens,frames[-1].usage.completion_tokens)
client.close()
