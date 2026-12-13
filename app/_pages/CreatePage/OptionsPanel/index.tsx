import dynamic from 'next/dynamic'

const DynamicOptionsPanel = dynamic(() => import('./optionsPanel'), {
  loading: () => null
})

export default function OptionsPanel(props: any) {
  return <DynamicOptionsPanel {...props} />
}
