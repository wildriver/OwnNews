/** Google Play への導線用の再生マーク（単色・currentColorで着色）。 */
export function GooglePlayLogo({ className }: { className?: string }) {
    return (
        <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
            <path d="M4.2 2.3c-.25.27-.4.68-.4 1.2v17c0 .52.15.93.4 1.2l.07.06L13.8 12.2v-.2L4.27 2.24l-.07.06zM16.97 15.38l-3.17-3.18v-.2l3.17-3.18.07.04 3.76 2.14c1.07.61 1.07 1.6 0 2.2l-3.76 2.14-.07.04zM17.04 15.34L13.8 12.1 4.2 21.7c.36.38.94.42 1.6.05l11.24-6.41M17.04 8.86L5.8 2.45c-.66-.37-1.24-.33-1.6.05l9.6 9.6 3.24-3.24z" />
        </svg>
    )
}
