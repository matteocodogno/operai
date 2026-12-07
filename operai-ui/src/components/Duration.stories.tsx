import type { Meta, StoryObj } from '@storybook/react-vite'
import { Duration } from './Duration'

/**
 * Hours worked as a figure, in whole minutes: "2 h 30" for the eye, "2 hours, 30 minutes" for a screen reader. Use it
 * wherever a duration is a value (a list, a total, a fact); in a sentence, format the spoken form with `formatDuration`.
 */
const meta = {
  title: 'Components/Content/Duration',
  component: Duration,
  tags: ['autodocs'],
  args: { minutes: 150 },
  argTypes: { minutes: { control: { type: 'number', min: 0, step: 30 } } },
} satisfies Meta<typeof Duration>
export default meta

type Story = StoryObj<typeof meta>

export const Playground: Story = {}

/** Whole hours, minutes only, and both. */
export const Forms: Story = {
  parameters: { controls: { disable: true } },
  render: () => (
    <ul className="flex flex-col gap-2 text-sm">
      <li>
        <Duration minutes={120} />
      </li>
      <li>
        <Duration minutes={30} />
      </li>
      <li>
        <Duration minutes={150} />
      </li>
    </ul>
  ),
}
