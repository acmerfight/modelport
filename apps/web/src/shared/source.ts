// 仅折叠跟踪参数，保留区分页面的查询条件和锚点。跳转始终使用已验证的原始网址。
export function sourceIdentity(href: string) {
    const url = URL.parse(href);
    if (!url) {
        return href;
    }
    for (const name of [...url.searchParams.keys()]) {
        if (/^utm_(source|medium|campaign|term|content)$/i.test(name)) {
            url.searchParams.delete(name);
        }
    }
    if (url.pathname.endsWith("/")) {
        url.pathname = url.pathname.slice(0, -1);
    }
    return url.href;
}
